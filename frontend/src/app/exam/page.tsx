"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import LockdownWrapper from "@/components/LockdownWrapper";
import {
  API_BASE_URL,
  StudentQuestion,
  getStudentExam,
} from "@/lib/api";

const MAX_VIOLATIONS = 3;

interface ExamBundle {
  exam_id: string;
  title: string;
  time_limit_minutes: number;
  questions: (StudentQuestion & { correct_answer: string })[];
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function StudentExamContent() {
  const searchParams = useSearchParams();
  const examId = searchParams.get("id") || "";

  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [bundle, setBundle] = useState<ExamBundle | null>(null);

  const [stage, setStage] = useState<"intro" | "active" | "submitted">("intro");
  const [studentName, setStudentName] = useState<string>("");
  const [attemptStarted, setAttemptStarted] = useState<boolean>(false);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [violations, setViolations] = useState<number>(0);
  const [result, setResult] = useState<any>(null);

  const submittedRef = useRef<boolean>(false);

  // Load bundle from backend
  useEffect(() => {
    if (!examId) {
      setLoading(false);
      setErrorMsg("Invalid link.");
      return;
    }

    // Check cookie for previous attempt
    const cookie = document.cookie.split('; ').find(row => row.startsWith(`exam_${examId}=`));
    if (cookie && cookie.split('=')[1] === 'submitted') {
        setLoading(false);
        setErrorMsg("You have already completed this exam.");
        return;
    }

    (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}`);
        if (!res.ok) throw new Error("Could not load exam.");
        const data = await res.json();
        setBundle(data);
        
        // Restore progress if exists in localStorage
        const saved = localStorage.getItem(`exam_${examId}_progress`);
        if (saved) {
            const { answers: savedAnswers, expiresAt: savedExpires } = JSON.parse(saved);
            if (savedExpires > Date.now() / 1000) {
                setAnswers(savedAnswers);
                setExpiresAt(savedExpires);
            }
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Error.");
      } finally {
        setLoading(false);
      }
    })();
  }, [examId]);

  const handleSubmit = useCallback(async (autoSubmitted: boolean) => {
    if (!bundle || submittedRef.current) return;
    submittedRef.current = true;

    // Instant Client-Side Grading
    let score = 0;
    bundle.questions.forEach(q => {
        if (answers[String(q.id)]?.toLowerCase().trim() === q.correct_answer.toLowerCase().trim()) {
            score++;
        }
    });

    const finalResult = {
        student_name: studentName,
        score,
        total: bundle.questions.length,
        percentage: (score / bundle.questions.length) * 100,
        violations,
        auto_submitted: autoSubmitted
    };
    
    setResult(finalResult);
    setStage("submitted");
    localStorage.removeItem(`exam_${examId}_progress`);
    document.cookie = `exam_${examId}=submitted; max-age=86400; path=/`;
  }, [answers, bundle, examId, studentName, violations]);

  // Timer
  useEffect(() => {
    if (stage !== "active" || !expiresAt) return;
    const tick = () => {
      const secs = Math.max(0, expiresAt - Date.now() / 1000);
      setRemainingSeconds(secs);
      if (secs <= 0 && !submittedRef.current) handleSubmit(true);
      
      // Save progress
      localStorage.setItem(`exam_${examId}_progress`, JSON.stringify({answers, expiresAt}));
    };
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [expiresAt, handleSubmit, stage, answers, examId]);

  const handleStartExam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundle) return;
    
    const duration = expiresAt ? (expiresAt - Date.now()/1000) : (bundle.time_limit_minutes * 60);
    setExpiresAt(Date.now() / 1000 + duration);
    
    setAttemptStarted(true);
    setStage("active");
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
  };

  const handleViolation = (reason: string, count: number) => {
    setViolations(count);
    if (count >= MAX_VIOLATIONS) handleSubmit(true);
  };

  if (loading) return <div>Loading...</div>;
  if (errorMsg) return <div>{errorMsg}</div>;
  if (!bundle) return null;

  if (stage === "intro") {
    return (
      <div className="p-8 max-w-lg mx-auto">
        <h1 className="text-2xl font-bold">{bundle.title}</h1>
        <form onSubmit={handleStartExam} className="mt-6">
            <input required placeholder="Name" onChange={e => setStudentName(e.target.value)} className="border p-2 w-full mb-4"/>
            <button type="submit" className="bg-indigo-600 text-white p-3 w-full rounded">Start Exam</button>
        </form>
      </div>
    );
  }

  if (stage === "submitted") {
    return (
      <div className="p-8 max-w-lg mx-auto text-center">
        <h1 className="text-2xl font-bold">Exam Finished</h1>
        <p className="mt-4">Score: {result.score} / {result.total} ({result.percentage}%)</p>
        <p>Violations: {result.violations}</p>
      </div>
    );
  }

  const q = bundle.questions[currentIdx];
  return (
    <LockdownWrapper active={true} onViolation={handleViolation} onMaxViolationsReached={() => handleSubmit(true)}>
        <div className="p-6 max-w-2xl mx-auto">
            <div className="flex justify-between items-center mb-6">
                <h2 className="font-bold">{bundle.title}</h2>
                <span className="font-mono bg-slate-900 text-white px-3 py-1 rounded">{formatTime(remainingSeconds)}</span>
            </div>
            
            <div className="bg-white p-6 rounded-lg border">
                <p className="font-medium mb-4">{q.text}</p>
                {q.type === 'multiple_choice' ? q.options?.map((opt, i) => (
                    <button key={i} onClick={() => setAnswers({...answers, [q.id]: opt})} className={`block w-full border p-3 mb-2 rounded ${answers[q.id] === opt ? 'bg-indigo-50 border-indigo-600' : ''}`}>{opt}</button>
                )) : (
                    <textarea onChange={e => setAnswers({...answers, [q.id]: e.target.value})} value={answers[q.id] || ''} className="w-full border p-3 rounded" />
                )}
            </div>

            <div className="mt-6 flex justify-between">
                <button onClick={() => setCurrentIdx(Math.max(0, currentIdx-1))}>Prev</button>
                {currentIdx < bundle.questions.length - 1 ? 
                    <button onClick={() => setCurrentIdx(Math.min(bundle.questions.length-1, currentIdx+1))}>Next</button> :
                    <button onClick={() => handleSubmit(false)} className="bg-emerald-600 text-white px-6 py-2 rounded">Submit</button>
                }
            </div>
        </div>
    </LockdownWrapper>
  );
}

export default function StudentExamPage() {
  return <Suspense fallback={<div>Loading...</div>}><StudentExamContent /></Suspense>;
}
