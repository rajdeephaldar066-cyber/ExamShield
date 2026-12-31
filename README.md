# ExamShield — Cheat-Proof Exam Interface

A cross-platform web-based examination platform (Android, Windows, Linux browsers) with two separate instances:

1. **Teacher Studio (`/`)**: Upload a `.pdf`, `.txt`, `.md`, or `.zip` file (or paste text), parse questions with Gemini AI using the permanently stored backend API key, review/edit questions, and publish a shareable student link.
2. **Student Exam Instance (`/exam?id=<exam_id>`)**: Isolated, locked-down exam interface with fullscreen enforcement, tab-switch/focus violation logging, copy/paste/right-click blocking, server-synced countdown timer, and server-side grading (correct answers are never exposed to the client).

## Structure
- `backend/` — FastAPI backend (`main.py`, `services/ai_parser.py`, `services/doc_extractor.py`)
- `frontend/` — Next.js static-exportable web app (`output: "export"` ready for GitHub Pages)
- `docs/PROMPTS.md` — Prompt engineering guidelines

## 1. Backend Setup & One-Time API Key
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Set your Gemini API key **once** (saved permanently to `backend/.env`, gitignored):
- Either from the Teacher Studio UI (**Set API Key (One-Time)** button), OR
- Via curl:
  ```bash
  curl -X POST http://localhost:8000/api/v1/config/set-api-key \
    -H "Content-Type: application/json" \
    -d '{"api_key": "YOUR_GEMINI_API_KEY"}'
  ```
- Or create `backend/.env` manually with `GEMINI_API_KEY=YOUR_GEMINI_API_KEY`.

## 2. Frontend Setup & Development
```bash
cd frontend
npm install
npm run dev
```
- Teacher Studio: `http://localhost:3000/`
- Student Exam: `http://localhost:3000/exam?id=<exam_id>`

## 3. Static Build for GitHub Pages
Set `NEXT_PUBLIC_API_URL` to your deployed backend URL when building:
```bash
cd frontend
NEXT_PUBLIC_API_URL=https://your-backend-url.example.com npm run build
```
The static site is emitted to `frontend/out/`.
