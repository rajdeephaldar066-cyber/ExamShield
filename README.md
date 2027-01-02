# ExamShield

> **Platform migration in progress:** ExamShield is being rebuilt around Bring Your Own Cloudflare Account (BYOC). Each personal teacher connects their own Cloudflare account; an institution administrator connects the institution's account and invited teachers use that institution infrastructure without needing Cloudflare accounts. See [the BYOC architecture](docs/BYOC_ARCHITECTURE.md), [Google authentication implementation](docs/GOOGLE_AUTHENTICATION.md), and [Cloudflare connection guide](docs/CLOUDFLARE_ACCOUNT_CONNECTION.md). Production login uses same-site HTTPS sibling subdomains for the GitHub Pages frontend and control-plane API; see [deployment origin requirements](docs/DEPLOYMENT_ORIGINS.md).
>
> The teacher-hosted FastAPI workflow documented below describes the existing implementation inherited from the current feature branch. It is not the target architecture for the new multi-tenant platform. The BYOC onboarding and provisioning flow is not live yet.
>
> Deployment guides: [central control plane](docs/CONTROL_PLANE_DEPLOYMENT.md), [API hostname proxy](api-proxy/README.md), and [production origins](docs/DEPLOYMENT_ORIGINS.md). [BYOC frontend migration](docs/BYOC_FRONTEND_MIGRATION.md).

ExamShield is a browser-based exam interface with a temporary, teacher-hosted session server.

## Architecture

- **Teacher Studio (/) **: creates and reviews questions, then publishes an exam to the teacher's temporary server.
- **Student Exam (/exam/)**: fetches questions from that server. Correct answers are not sent to student browsers.
- **Teacher Tracking (/tracking/)**: a private dashboard showing names, progress, submissions, scores, correct/wrong answers, percentages and violations.

GitHub Pages hosts only the static frontend. It is not a backend and cannot receive or store student attempts. During a live session, the teacher's computer runs the FastAPI backend and stores session data in a local SQLite database.

## Run the teacher server

On the teacher's computer:

~~~bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
~~~

The server creates the SQLite database at backend/examshield.sqlite3 automatically. Keep this computer powered on and connected for the entire exam.

### Make the teacher server reachable over HTTPS

Because the student website is hosted over HTTPS, browsers require the API to use HTTPS too. For remote students, expose the local service through a secure tunnel. For example, with Cloudflare Tunnel installed:

~~~bash
cloudflared tunnel --url http://localhost:8000
~~~

Cloudflare Tunnel prints a temporary HTTPS address. Paste that exact address into **Teacher Server HTTPS URL** in the Teacher Studio. The address is session-specific; create a new one when needed. Keep the tunnel running alongside FastAPI.

Do not enter http://localhost:8000 into the public GitHub Pages site. On a student's device, localhost means that student's own device, not the teacher's computer.

## Publish and run an exam

1. Start FastAPI on the teacher's computer.
2. Start the secure tunnel and copy its HTTPS address.
3. Open the ExamShield Teacher Studio and enter the tunnel address.
4. Set **Maximum Student Attempts** to the number of students expected to sit the exam.
5. Publish the exam. The Teacher Studio displays one unique access code per configured student. Distribute one code to each student individually; do not post the full code list publicly.
6. Share only the **Student exam link** with students. Each student enters their name and assigned access code before starting.
7. Keep the **Teacher tracking page** private. It contains a bearer token that grants access to the session results.
8. Keep the teacher computer, FastAPI process and tunnel online until the session is complete.

The server enforces the maximum number of registered attempts and validates a unique, single-use student access code for each attempt. Codes are stored as hashes on the teacher server. A redeemed code is bound to its registered browser attempt and cannot be reused on another device. The browser-generated client ID allows an in-progress attempt to resume when the same browser reconnects.

Student devices send answer-progress heartbeats every 30 seconds. The teacher tracking page refreshes every 30 seconds. Final answers are graded by the server, not by student JavaScript. Once the configured number of attempts has been registered and all those attempts have submitted (including server-timed-out attempts), the session is marked complete and automatic tracking stops.

Set the student limit to the actual number of expected students. If fewer attempts are registered than the limit, the tracking page remains live because the server cannot know whether more students are still expected.

## Data and security notes

- Student names, heartbeat answer snapshots and final results are stored in the teacher computer's SQLite database.
- Keep the teacher tracking link private and protect the teacher computer. Delete the SQLite database after preserving any records you need.
- The attempt cap limits registered browser attempts; it cannot prove a real-world identity. A student using a different device or clearing browser storage can appear as a new browser. Strict roster enforcement would require a separate one-time student-code feature.
- Browser lockdown controls are deterrents, not a guarantee against a technically capable or determined student.
- Do not use this demonstration for confidential or sensitive student data.

## Frontend development

~~~bash
cd frontend
npm install
npm run dev
~~~

The static frontend can also be built for GitHub Pages:

~~~bash
cd frontend
npm run build
~~~
